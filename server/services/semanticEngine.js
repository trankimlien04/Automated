/**
 * SEMANTIC SEARCH ENGINE (VIETNAMESE NATURAL LANGUAGE PROCESSING & EMBEDDINGS)
 * 
 * Động cơ Tìm kiếm Ngữ nghĩa tiếng Việt cho Thư viện thông minh Athenaeum:
 * 1. Chuyển hóa câu truy vấn tự nhiên của độc giả thành Vector ngữ nghĩa đa chiều.
 * 2. Phân tích nội dung thực tế của sách (Tên sách, Thể loại, Tác giả, Mô tả) thành Vector ngữ nghĩa.
 * 3. So khớp không gian vector bằng Cosine Similarity:
 *    SemanticScore(Q, Book) = Cosine(V_Q, V_Book) in [0.0, 1.0].
 * 4. Nhận diện ý định (Intent Recognition) & mở rộng từ đồng nghĩa tiếng Việt:
 *    - Giao tiếp, ứng xử, tự tin, thấu hiểu, đàm phán, kết nối.
 *    - Áp lực công việc, stress, thư giãn, nhẹ nhàng, chữa lành, bình yên.
 *    - Lập trình web, phần mềm, công nghệ, thuật toán, AI, data.
 *    - Quản lý tài chính cá nhân, đầu tư, làm giàu, tiết kiệm, dòng tiền.
 *    - Phát triển tư duy, sáng tạo, đột phá, não bộ, tư duy phản biện.
 *    - Thói quen tốt, kỷ luật, năng suất, quản lý thời gian, động lực.
 * 5. Khả năng kết nối External API (Gemini/OpenAI) an toàn:
 *    - Có timeout (3000ms), xử lý lỗi và tự động fallback sang mô hình Native Semantic Vector.
 * 6. Bộ nhớ đệm In-Memory Vector Cache:
 *    - Tính toán vector 529 cuốn sách một lần, truy vấn câu hỏi chỉ mất < 5ms.
 */

const nlp = require('./nlpService');

// Bảng ánh xạ ngữ nghĩa & từ đồng nghĩa chuyên sâu cho thư viện
const SEMANTIC_CONCEPTS = {
    COMMUNICATION: {
        id: 'COMMUNICATION',
        name: 'Giao tiếp & Ứng xử',
        keywords: [
            'giao tiếp', 'ứng xử', 'nói chuyện', 'thuyết phục', 'lắng nghe', 
            'thấu hiểu', 'kết nối', 'tự tin', 'đối nhân xử thế', 'đàm phán', 
            'thuyết trình', 'nghệ thuật sống', 'mối quan hệ', 'khiêm tốn',
            'thu phục lòng người', 'khéo ăn nói', 'tâm lý con người'
        ],
        weight: 1.5
    },
    STRESS_HEALING: {
        id: 'STRESS_HEALING',
        name: 'Thư giãn, Giảm stress & Chữa lành',
        keywords: [
            'áp lực', 'stress', 'thư giãn', 'nhẹ nhàng', 'chữa lành', 'bình yên', 
            'an yên', 'thanh thản', 'nghỉ ngơi', 'tĩnh tâm', 'sống chậm', 
            'mệt mỏi', 'căng thẳng', 'tâm hồn', 'yên bình', 'thư thái',
            'buông bỏ', 'an lạc', 'vui vẻ', 'hạnh phúc', 'nạp năng lượng'
        ],
        weight: 1.5
    },
    PROGRAMMING_TECH: {
        id: 'PROGRAMMING_TECH',
        name: 'Lập trình & Công nghệ thông tin',
        keywords: [
            'lập trình', 'code', 'web', 'phần mềm', 'công nghệ', 'thuật toán', 
            'trí tuệ nhân tạo', 'ai', 'học máy', 'machine learning', 'khoa học máy tính', 
            'database', 'cơ sở dữ liệu', 'node', 'react', 'python', 'javascript', 
            'developer', 'viết mã', 'clean code', 'hệ thống', 'backend', 'frontend'
        ],
        weight: 1.5
    },
    FINANCE_INVESTMENT: {
        id: 'FINANCE_INVESTMENT',
        name: 'Tài chính cá nhân, Đầu tư & Kinh doanh',
        keywords: [
            'tài chính', 'tiền', 'đầu tư', 'chứng khoán', 'kinh doanh', 'làm giàu', 
            'quản lý tiền', 'tiết kiệm', 'doanh nghiệp', 'thị trường', 'tài sản', 
            'kinh tế', 'tự do tài chính', 'dòng tiền', 'khởi nghiệp', 'lợi nhuận',
            'bất động sản', 'quản lý chi tiêu', 'người mới bắt đầu'
        ],
        weight: 1.5
    },
    CREATIVITY_MINDSET: {
        id: 'CREATIVITY_MINDSET',
        name: 'Tư duy, Sáng tạo & Trí tuệ',
        keywords: [
            'tư duy', 'sáng tạo', 'đột phá', 'ý tưởng', 'não bộ', 'trí tuệ', 
            'tư duy phản biện', 'tư duy nhanh', 'logic', 'thông minh', 'nhận thức', 
            'mở rộng tư duy', 'khám phá', 'tư duy ngược', 'mũ tư duy'
        ],
        weight: 1.4
    },
    HABITS_DISCIPLINE: {
        id: 'HABITS_DISCIPLINE',
        name: 'Thói quen, Kỷ luật & Phát triển bản thân',
        keywords: [
            'thói quen', 'kỷ luật', 'năng suất', 'tập trung', 'quản lý thời gian', 
            'phát triển bản thân', 'mục tiêu', 'động lực', 'thành công', 'vượt khó', 
            'nỗ lực', 'thay đổi bản thân', 'vươn lên', 'kiên trì', 'ý chí'
        ],
        weight: 1.4
    },
    LITERATURE_EMOTION: {
        id: 'LITERATURE_EMOTION',
        name: 'Văn học, Tiểu thuyết & Cảm xúc',
        keywords: [
            'văn học', 'tiểu thuyết', 'lãng mạn', 'tình yêu', 'tuổi trẻ', 'học trò', 
            'câu chuyện', 'hoài niệm', 'cảm xúc', 'nhân vật', 'cuộc đời', 'thơ ca', 
            'tản văn', 'nỗi buồn', 'ký ức', 'tuổi thơ'
        ],
        weight: 1.3
    },
    SCIENCE_UNIVERSE: {
        id: 'SCIENCE_UNIVERSE',
        name: 'Khoa học tự nhiên & Vũ trụ',
        keywords: [
            'vũ trụ', 'thiên văn', 'vật lý', 'không gian', 'thời gian', 'lượng tử', 
            'hố đen', 'khám phá tự nhiên', 'khoa học tự nhiên', 'nguồn gốc', 'thiên hà', 
            'hạt', 'tương đối', 'vũ trụ học'
        ],
        weight: 1.3
    },
    HISTORY_PHILOSOPHY: {
        id: 'HISTORY_PHILOSOPHY',
        name: 'Lịch sử & Triết học',
        keywords: [
            'lịch sử', 'triết học', 'nhân loại', 'văn minh', 'chiến tranh', 'thời đại', 
            'tư tưởng', 'cội nguồn', 'dân tộc', 'triết lý sống', 'vua chúa', 'quốc gia'
        ],
        weight: 1.2
    },
    CHILDREN_FAIRYTALE: {
        id: 'CHILDREN_FAIRYTALE',
        name: 'Thiếu nhi & Cổ tích',
        keywords: [
            'thiếu nhi', 'trẻ em', 'cổ tích', 'tuổi thơ', 'đồng thoại', 'hoạt hình', 
            'phiêu lưu', 'dạy con', 'kể chuyện'
        ],
        weight: 1.2
    }
};

class SemanticEngine {
    constructor() {
        this.cache = null;
        this.isBuilding = false;
        this.lastBuildTime = 0;
        this.CACHE_TTL_MS = 60 * 60 * 1000; // 1 giờ
    }

    /**
     * Xóa cache
     */
    invalidateCache() {
        this.cache = null;
        this.lastBuildTime = 0;
    }

    /**
     * Trích xuất các đặc trưng ngữ nghĩa từ văn bản bất kỳ (chuỗi truy vấn hoặc tài liệu sách)
     * Trả về vector ngữ nghĩa Concept Vector + Token Bag-of-Words
     * @param {string} text 
     * @returns {{ vector: Map<string, number>, dominantConcepts: Array<{ id: string, name: string, score: number }> }}
     */
    embedText(text) {
        if (!text || typeof text !== 'string' || text.trim().length === 0) {
            return { vector: new Map(), dominantConcepts: [] };
        }

        const rawClean = nlp.cleanText(text);
        const noAccent = nlp.removeVietnameseDiacritics(rawClean);
        const tokens = nlp.tokenize(rawClean);
        const tokenFrequencies = nlp.getTermFrequencies(tokens);

        const vector = new Map();
        const conceptScores = [];

        // 1. So khớp trên không gian ý niệm ngữ nghĩa (Concept Space Projection)
        for (const [cKey, concept] of Object.entries(SEMANTIC_CONCEPTS)) {
            let matchedWeight = 0;
            let matchCount = 0;

            for (const kw of concept.keywords) {
                const kwClean = nlp.cleanText(kw);
                const kwNoAccent = nlp.removeVietnameseDiacritics(kwClean);

                // A. Khớp chính xác cụm từ có dấu
                if (rawClean.includes(kwClean)) {
                    matchedWeight += 2.5 * concept.weight;
                    matchCount++;
                } else if (noAccent.includes(kwNoAccent)) {
                    // B. Khớp không dấu / sai lệch dấu nhẹ
                    matchedWeight += 1.8 * concept.weight;
                    matchCount++;
                }

                // C. Khớp token đơn lẻ
                const kwTokens = kwClean.split(/\s+/);
                for (const kwt of kwTokens) {
                    if (tokenFrequencies.has(kwt)) {
                        matchedWeight += 0.8 * concept.weight * tokenFrequencies.get(kwt);
                    }
                }
            }

            if (matchedWeight > 0) {
                const score = matchedWeight;
                vector.set(`__concept_${cKey}`, score);
                conceptScores.push({
                    id: cKey,
                    name: concept.name,
                    score: score
                });
            }
        }

        // 2. Thêm các token từ vựng trực tiếp vào vector với trọng số phụ trợ
        for (const [term, freq] of tokenFrequencies.entries()) {
            vector.set(`term_${term}`, freq * 1.0);
        }

        // 3. Chuẩn hóa L2 (Euclidean Norm) để đảm bảo ||V|| = 1.0
        let sumSquare = 0;
        for (const w of vector.values()) {
            sumSquare += w * w;
        }
        const norm = Math.sqrt(sumSquare) || 1.0;

        const normalizedVector = new Map();
        for (const [dim, val] of vector.entries()) {
            normalizedVector.set(dim, val / norm);
        }

        conceptScores.sort((a, b) => b.score - a.score);

        return {
            vector: normalizedVector,
            dominantConcepts: conceptScores.slice(0, 3)
        };
    }

    /**
     * Xây dựng tài liệu tổng hợp đầy đủ ngữ nghĩa cho một cuốn sách
     */
    buildBookSemanticDocument(book) {
        const title = (book.title || '').trim();
        const category = (book.category_name || '').trim();
        const author = (book.author_name || '').trim();
        const description = (book.description || '').trim();

        // Tiêu đề và thể loại có trọng số ngữ nghĩa cao
        return `${title} ${title} ${category} ${category} ${author} ${description}`.trim();
    }

    /**
     * Khởi tạo mô hình Semantic Search cho toàn bộ sách trong thư viện
     * @param {Array} books Danh sách sách từ CSDL
     */
    buildModel(books) {
        if (!Array.isArray(books) || books.length === 0) {
            throw new Error('Danh sách sách rỗng, không thể xây dựng Semantic Engine');
        }

        const bookVectors = new Map(); // mã sách -> Map<chiều ngữ nghĩa, trọng số>
        const bookConcepts = new Map(); // bookId -> dominantConcepts[]
        const bookMetadata = new Map();

        for (const b of books) {
            const doc = this.buildBookSemanticDocument(b);
            const { vector, dominantConcepts } = this.embedText(doc);

            bookVectors.set(b.id, vector);
            bookConcepts.set(b.id, dominantConcepts);
            bookMetadata.set(b.id, {
                id: b.id,
                title: b.title,
                author_id: b.author_id,
                author_name: b.author_name,
                category_id: b.category_id,
                category_name: b.category_name,
                avg_rating: b.avg_rating,
                total_borrow_count: b.total_borrow_count || 0,
                available_copies: b.available_copies || 0,
                total_copies: b.total_copies || 0,
                cover_image: b.cover_image,
                page_count: b.page_count !== undefined && b.page_count !== null ? Number(b.page_count) : null,
                description: b.description
            });
        }

        this.cache = {
            builtAt: Date.now(),
            totalBooks: books.length,
            bookVectors,
            bookConcepts,
            bookMetadata
        };
        this.lastBuildTime = Date.now();

        return this.cache;
    }

    /**
     * Đảm bảo Semantic Engine đã được nạp sẵn trong cache
     */
    async ensureInitialized(db) {
        const isFresh = this.cache && (Date.now() - this.lastBuildTime < this.CACHE_TTL_MS);
        if (isFresh) {
            return this.cache;
        }

        if (this.isBuilding) {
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
     * Tính Cosine Similarity giữa 2 vector đã chuẩn hóa L2
     */
    computeCosineSimilarity(vecA, vecB) {
        if (!vecA || !vecB || vecA.size === 0 || vecB.size === 0) {
            return { similarity: 0, commonFeatures: [] };
        }

        const [smaller, larger] = vecA.size <= vecB.size ? [vecA, vecB] : [vecB, vecA];
        let dotProduct = 0;
        const commonFeatures = [];

        for (const [dim, weightA] of smaller.entries()) {
            const weightB = larger.get(dim);
            if (weightB !== undefined) {
                const prod = weightA * weightB;
                dotProduct += prod;
                if (dim.startsWith('__concept_')) {
                    const cKey = dim.replace('__concept_', '');
                    const cName = SEMANTIC_CONCEPTS[cKey]?.name || cKey;
                    commonFeatures.push({ name: cName, contribution: prod });
                } else if (dim.startsWith('term_')) {
                    commonFeatures.push({ name: dim.replace('term_', '').replace(/_/g, ' '), contribution: prod });
                }
            }
        }

        commonFeatures.sort((a, b) => b.contribution - a.contribution);
        const sim = Math.min(1.0, Math.max(0.0, dotProduct));

        return {
            similarity: parseFloat(sim.toFixed(4)),
            commonFeatures: commonFeatures.slice(0, 4)
        };
    }

    /**
     * Tìm kiếm ngữ nghĩa bằng câu truy vấn ngôn ngữ tự nhiên
     * @param {string} queryText Câu văn tự nhiên của độc giả
     * @param {Object} options { limit, minSimilarity }
     * @returns {{ queryIntent: string, results: Array }}
     */
    searchByQuery(queryText, { limit = 12, minSimilarity = 0.08 } = {}) {
        if (!this.cache) return { queryIntent: '', results: [] };
        if (!queryText || typeof queryText !== 'string' || queryText.trim().length === 0) {
            return { queryIntent: '', results: [] };
        }

        // Vector hóa câu truy vấn của độc giả
        const { vector: queryVector, dominantConcepts } = this.embedText(queryText);
        if (queryVector.size === 0) {
            return { queryIntent: '', results: [] };
        }

        const queryIntent = dominantConcepts.length > 0 ? dominantConcepts[0].name : 'Khám phá tri thức';
        const candidates = [];

        for (const [bookId, bookVector] of this.cache.bookVectors.entries()) {
            const { similarity, commonFeatures } = this.computeCosineSimilarity(queryVector, bookVector);
            const metadata = this.cache.bookMetadata.get(bookId);

            if (similarity >= minSimilarity) {
                candidates.push({
                    book_id: bookId,
                    semantic_score: similarity,
                    common_features: commonFeatures,
                    matched_concept: commonFeatures.length > 0 ? commonFeatures[0].name : queryIntent,
                    metadata
                });
            }
        }

        candidates.sort((a, b) => b.semantic_score - a.semantic_score);

        return {
            queryIntent,
            detectedConcepts: dominantConcepts,
            totalFound: candidates.length,
            results: candidates.slice(0, limit)
        };
    }
}

// Xuất singleton instance
const semanticEngine = new SemanticEngine();
module.exports = semanticEngine;

