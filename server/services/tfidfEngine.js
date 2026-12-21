/**
 * CONTENT-BASED FILTERING ENGINE (TF-IDF & COSINE SIMILARITY)
 * 
 * Triển khai mô hình không gian vector (Vector Space Model - VSM) thực sự:
 * 1. Tiền xử lý văn bản và sinh túi từ (Bag-of-Words) có trọng số:
 *    Document = (Title * 3.0) + (Category * 3.0) + (Author * 2.0) + Description
 * 2. Xây dựng ma trận tần suất từ nghịch đảo (TF-IDF) trên toàn bộ 529 đầu sách:
 *    - TF(t, d) = count(t, d) / total_tokens(d)
 *    - IDF(t) = 1 + ln((N + 1) / (DF(t) + 1))  [Smoothed IDF]
 *    - Vector được chuẩn hóa L2 (Unit Vector Euclidean Norm)
 * 3. Tính độ tương đồng Cosine chuẩn xác:
 *    CosineSim(V_a, V_b) = V_a . V_b / (||V_a|| * ||V_b||)
 * 4. Trí tuệ nhân tạo giải thích được (Explainable AI - XAI):
 *    Truy vết các từ khóa đóng góp tích cực nhất vào điểm số tương đồng
 * 5. Bộ nhớ đệm (In-Memory Vector Cache) thông minh:
 *    Chỉ tính toán lại khi danh mục sách thay đổi, truy vấn tức thời (< 5ms).
 */

const nlp = require('./nlpService');

class TfidfEngine {
    constructor() {
        this.cache = null;
        this.isBuilding = false;
        this.lastBuildTime = 0;
        this.CACHE_TTL_MS = 60 * 60 * 1000; // 1 giờ
    }

    /**
     * Xóa cache để buộc tính toán lại khi có sách mới nhập hoặc cập nhật
     */
    invalidateCache() {
        this.cache = null;
        this.lastBuildTime = 0;
    }

    /**
     * Tạo chuỗi văn bản tổng hợp có trọng số cho một cuốn sách
     */
    buildBookDocument(book) {
        const title = (book.title || '').trim();
        const category = (book.category_name || '').trim();
        const author = (book.author_name || '').trim();
        const description = (book.description || '').trim();

        const titlePart = title ? `${title} ${title} ${title}` : '';
        const catPart = category ? `${category} ${category} ${category}` : '';
        const authPart = author ? `${author} ${author}` : '';

        return `${titlePart} ${catPart} ${authPart} ${description}`.trim();
    }

    /**
     * Huấn luyện / Xây dựng ma trận TF-IDF trên toàn bộ danh mục sách
     * @param {Array} books Danh sách toàn bộ sách từ CSDL
     */
    buildModel(books) {
        if (!Array.isArray(books) || books.length === 0) {
            throw new Error('Danh sách sách rỗng, không thể xây dựng mô hình TF-IDF');
        }

        const N = books.length;
        const bookTokensMap = new Map(); // bookId -> string[]
        const dfMap = new Map(); // term -> number of docs containing term
        const bookMetadata = new Map(); // mã sách -> thông tin sách

        // 1. Phân tích token cho từng tài liệu và tính Document Frequency (DF)
        for (const book of books) {
            const docText = this.buildBookDocument(book);
            const tokens = nlp.tokenize(docText);
            bookTokensMap.set(book.id, tokens);
            bookMetadata.set(book.id, {
                id: book.id,
                title: book.title,
                author_id: book.author_id,
                author_name: book.author_name,
                category_id: book.category_id,
                category_name: book.category_name,
                avg_rating: book.avg_rating,
                total_borrow_count: book.total_borrow_count || 0,
                available_copies: book.available_copies || 0,
                total_copies: book.total_copies || 0,
                cover_image: book.cover_image,
                page_count: book.page_count !== undefined && book.page_count !== null ? Number(book.page_count) : null
            });

            // Tập hợp các từ duy nhất trong sách này để cập nhật DF
            const uniqueTermsInDoc = new Set(tokens);
            for (const term of uniqueTermsInDoc) {
                dfMap.set(term, (dfMap.get(term) || 0) + 1);
            }
        }

        // 2. Tính toán trọng số Inverse Document Frequency (IDF)
        const idfMap = new Map();
        for (const [term, df] of dfMap.entries()) {
            // Smoothed IDF chuẩn của Scikit-Learn: ln((N + 1) / (DF + 1)) + 1
            const idf = Math.log((N + 1) / (df + 1)) + 1.0;
            idfMap.set(term, idf);
        }

        // 3. Xây dựng vector TF-IDF và chuẩn hóa L2 cho từng cuốn sách
        const bookVectors = new Map(); // mã sách -> Map<từ khóa, trọng số đã chuẩn hóa>

        for (const [bookId, tokens] of bookTokensMap.entries()) {
            if (tokens.length === 0) {
                bookVectors.set(bookId, new Map());
                continue;
            }

            const tfMap = nlp.getTermFrequencies(tokens);
            const totalTokens = tokens.length;
            const rawVector = new Map();
            let sumSquare = 0;

            for (const [term, count] of tfMap.entries()) {
                const tf = count / totalTokens;
                const idf = idfMap.get(term) || 1.0;
                const weight = tf * idf;
                rawVector.set(term, weight);
                sumSquare += weight * weight;
            }

            // Chuẩn hóa L2 (Euclidean Norm)
            const norm = Math.sqrt(sumSquare) || 1.0;
            const normalizedVector = new Map();
            for (const [term, weight] of rawVector.entries()) {
                normalizedVector.set(term, weight / norm);
            }

            bookVectors.set(bookId, normalizedVector);
        }

        this.cache = {
            builtAt: Date.now(),
            booksCount: N,
            bookMetadata,
            bookVectors,
            idfMap,
            dfMap
        };
        this.lastBuildTime = Date.now();

        return this.cache;
    }

    /**
     * Đảm bảo mô hình đã được nạp sẵn trong bộ nhớ đệm
     */
    async ensureInitialized(db) {
        const isFresh = this.cache && (Date.now() - this.lastBuildTime < this.CACHE_TTL_MS);
        if (isFresh) {
            return this.cache;
        }

        if (this.isBuilding) {
            // Chờ nếu tiến trình khác đang build
            while (this.isBuilding) {
                await new Promise(r => setTimeout(r, 50));
            }
            if (this.cache) return this.cache;
        }

        this.isBuilding = true;
        try {
            const [books] = await db.query(`
                SELECT 
                    b.id,
                    b.title,
                    b.author_id,
                    b.category_id,
                    b.publisher_id,
                    b.published_year,
                    b.page_count,
                    b.description,
                    b.cover_image,
                    b.total_copies,
                    b.available_copies,
                    b.avg_rating,
                    c.name as category_name,
                    a.name as author_name,
                    (
                        SELECT COUNT(*) 
                        FROM borrow_records br 
                        JOIN book_copies bc ON br.book_copy_id = bc.id 
                        WHERE bc.book_id = b.id
                    ) as total_borrow_count
                FROM books b
                LEFT JOIN categories c ON b.category_id = c.id
                LEFT JOIN authors a ON b.author_id = a.id
                WHERE COALESCE(b.status, 'active') = 'active'
            `);

            return this.buildModel(books);
        } finally {
            this.isBuilding = false;
        }
    }

    /**
     * Tính Cosine Similarity giữa 2 vector TF-IDF đã chuẩn hóa L2
     * Vì cả hai vector đều có độ dài ||V|| = 1 nên CosineSim chính là tích vô hướng (Dot Product)
     * @param {Map<string, number>} vecA 
     * @param {Map<string, number>} vecB 
     * @returns {{ similarity: number, commonTerms: Array<{term: string, contribution: number}> }}
     */
    computeCosineSimilarity(vecA, vecB) {
        if (!vecA || !vecB || vecA.size === 0 || vecB.size === 0) {
            return { similarity: 0, commonTerms: [] };
        }

        // Duyệt trên vector có ít phần tử hơn để tối ưu hiệu năng O(min(|A|, |B|))
        const [smaller, larger] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
        let dotProduct = 0;
        const contributions = [];

        for (const [term, weightA] of smaller.entries()) {
            const weightB = larger.get(term);
            if (weightB !== undefined) {
                const prod = weightA * weightB;
                dotProduct += prod;
                contributions.push({
                    term: term.replace(/_/g, ' '),
                    contribution: prod
                });
            }
        }

        // Sắp xếp các từ khóa đóng góp nhiều nhất
        contributions.sort((a, b) => b.contribution - a.contribution);

        // Giới hạn trong khoảng [0, 1] để xử lý sai số số thực
        const sim = Math.min(1.0, Math.max(0.0, dotProduct));

        return {
            similarity: sim,
            commonTerms: contributions.slice(0, 5)
        };
    }

    /**
     * Tìm các cuốn sách tương đồng nhất với một cuốn sách cụ thể
     * (Phục vụ mục: "Sách tương tự cuốn bạn đang xem / đã đọc")
     */
    findSimilarBooks(bookId, limit = 6, excludeIds = new Set()) {
        if (!this.cache) return [];
        const targetVec = this.cache.bookVectors.get(Number(bookId));
        if (!targetVec) return [];

        const results = [];
        for (const [candId, candVec] of this.cache.bookVectors.entries()) {
            if (candId === Number(bookId) || excludeIds.has(candId)) continue;

            const { similarity, commonTerms } = this.computeCosineSimilarity(targetVec, candVec);
            if (similarity > 0.05) {
                results.push({
                    book_id: candId,
                    similarity: similarity,
                    common_terms: commonTerms,
                    metadata: this.cache.bookMetadata.get(candId)
                });
            }
        }

        return results
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, limit);
    }

    /**
     * Xây dựng Vector Hồ sơ Người dùng (User Profile Vector) từ lịch sử mượn & sở thích
     * @param {Array<{ book_id: number, rating?: number, recencyWeight?: number }>} borrowHistory 
     * @param {Object} preferences { favorite_categories, favorite_authors, preferred_topics }
     */
    buildUserProfileVector(borrowHistory, preferences = {}) {
        if (!this.cache) return new Map();

        const userTermWeights = new Map();
        let totalDocWeight = 0;

        // A. Học từ lịch sử mượn đọc thực tế
        if (Array.isArray(borrowHistory) && borrowHistory.length > 0) {
            for (const record of borrowHistory) {
                const bookVec = this.cache.bookVectors.get(record.book_id);
                if (!bookVec) continue;

                // Trọng số tương tác: Nếu đánh giá 5 sao thì tăng x1.8, 4 sao x1.3, mặc định x1.0
                let weight = 1.0;
                if (record.rating) {
                    if (record.rating >= 5) weight = 1.8;
                    else if (record.rating === 4) weight = 1.3;
                    else if (record.rating <= 2) weight = 0.5; // Đánh giá thấp thì giảm trọng số
                }
                if (record.recencyWeight) {
                    weight *= record.recencyWeight;
                }

                totalDocWeight += weight;
                for (const [term, w] of bookVec.entries()) {
                    userTermWeights.set(term, (userTermWeights.get(term) || 0) + (w * weight));
                }
            }
        }

        // B. Kết hợp sở thích tự khai báo (Explicit Preferences)
        if (preferences) {
            // 1. Thể loại yêu thích
            if (Array.isArray(preferences.favorite_categories) && preferences.favorite_categories.length > 0) {
                for (const meta of this.cache.bookMetadata.values()) {
                    if (preferences.favorite_categories.includes(meta.category_id)) {
                        const bookVec = this.cache.bookVectors.get(meta.id);
                        if (bookVec) {
                            const prefBoost = 0.4;
                            totalDocWeight += prefBoost;
                            for (const [term, w] of bookVec.entries()) {
                                userTermWeights.set(term, (userTermWeights.get(term) || 0) + (w * prefBoost));
                            }
                        }
                    }
                }
            }

            // 2. Từ khóa chủ đề tự nhập
            if (preferences.preferred_topics && typeof preferences.preferred_topics === 'string') {
                const topicTokens = nlp.tokenize(preferences.preferred_topics);
                const topicWeight = 1.2;
                totalDocWeight += topicWeight;
                for (const token of topicTokens) {
                    const idf = this.cache.idfMap.get(token) || 1.0;
                    userTermWeights.set(token, (userTermWeights.get(token) || 0) + (idf * topicWeight));
                }
            }
        }

        // C. Chuẩn hóa L2 cho User Vector
        if (userTermWeights.size === 0) return new Map();

        let sumSquare = 0;
        for (const val of userTermWeights.values()) {
            sumSquare += val * val;
        }
        const norm = Math.sqrt(sumSquare) || 1.0;

        const normalizedUserVector = new Map();
        for (const [term, val] of userTermWeights.entries()) {
            normalizedUserVector.set(term, val / norm);
        }

        return normalizedUserVector;
    }

    /**
     * Thuật toán Gợi ý Content-Based Filtering cho độc giả
     */
    recommendForUser(userProfileVector, { excludeBookIds = new Set(), limit = 12 } = {}) {
        if (!this.cache || !userProfileVector || userProfileVector.size === 0) {
            return [];
        }

        const candidates = [];
        for (const [bookId, bookVec] of this.cache.bookVectors.entries()) {
            if (excludeBookIds.has(bookId)) continue;

            const { similarity, commonTerms } = this.computeCosineSimilarity(userProfileVector, bookVec);
            const meta = this.cache.bookMetadata.get(bookId);

            candidates.push({
                book_id: bookId,
                cosine_similarity: similarity,
                common_terms: commonTerms,
                metadata: meta
            });
        }

        // Sắp xếp giảm dần theo độ tương đồng Cosine thực sự
        candidates.sort((a, b) => b.cosine_similarity - a.cosine_similarity);

        return candidates.slice(0, limit);
    }
}

// Xuất singleton instance
const tfidfEngine = new TfidfEngine();
module.exports = tfidfEngine;
